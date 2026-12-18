import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { dataDir, db, withTransaction } from '../db.ts';
import { requireAdmin, requireAuth, type AuthRequest } from '../auth.ts';
import { recordAudit } from '../audit.ts';

export const inventoryRouter = Router();

interface PourVariantInput {
  id?: number;
  label?: string;
  volumeMl?: number;
  sellingPrice?: number;
  isActive?: boolean;
}

interface NormalizedPourVariant {
  label: string;
  volumeMl: number;
  sellingPrice: number;
}

function sanitizeProductImageUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\/api\/uploads\/products\/[a-zA-Z0-9._-]+$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed.slice(0, 1000);
    }
  } catch {
    // Reject invalid URL or unsafe schemes like javascript:
  }
  return null;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function round4(n: number): number {
  return Number(n.toFixed(4));
}

function normalizePourVariantsInput(
  rawVariants: PourVariantInput[] | undefined,
  allowShotSales: boolean,
  fallbackMl: number,
  fallbackPrice: number
): NormalizedPourVariant[] {
  if (!allowShotSales) return [];
  const cleaned: NormalizedPourVariant[] = [];
  if (Array.isArray(rawVariants)) {
    for (const v of rawVariants) {
      if (v.isActive === false) continue;
      const volumeMl = Math.round(Number(v.volumeMl ?? 0));
      const sellingPrice = Math.max(0, round2(Number(v.sellingPrice ?? 0)));
      if (!Number.isFinite(volumeMl) || volumeMl <= 0) continue;
      const defaultLabel =
        volumeMl >= 125 ? `${volumeMl}ml Glass` : volumeMl === 60 ? 'Double Shot' : `${volumeMl}ml Shot`;
      const label = (v.label ?? '').trim() || defaultLabel;
      cleaned.push({ label: label.slice(0, 60), volumeMl, sellingPrice });
    }
  }

  if (cleaned.length === 0 && fallbackMl > 0) {
    const defaultLabel =
      fallbackMl >= 125 ? `${fallbackMl}ml Glass` : fallbackMl === 60 ? 'Double Shot' : 'Single Shot';
    cleaned.push({
      label: defaultLabel,
      volumeMl: Math.round(fallbackMl),
      sellingPrice: Math.max(0, round2(fallbackPrice)),
    });
  }

  return cleaned;
}

function syncPourVariants(
  productId: number,
  ownerId: 'ADMIN_1' | 'ADMIN_2',
  variants: NormalizedPourVariant[]
): void {
  db.prepare(`DELETE FROM product_pour_variants WHERE product_id = ?`).run(productId);
  variants.forEach((v, idx) => {
    db.prepare(
      `INSERT INTO product_pour_variants (
        product_id, owner_id, label, volume_ml, selling_price, is_active, sort_order
      ) VALUES (?, ?, ?, ?, ?, 1, ?)`
    ).run(productId, ownerId, v.label, v.volumeMl, v.sellingPrice, idx);
  });
}

function attachPourVariants(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r['id']));
  const placeholders = ids.map(() => '?').join(',');
  const variants = db
    .prepare(
      `SELECT id, product_id, owner_id, label, volume_ml, selling_price, is_active, sort_order
       FROM product_pour_variants
       WHERE product_id IN (${placeholders}) AND is_active = 1
       ORDER BY sort_order ASC, id ASC`
    )
    .all(...ids);

  const byProduct = new Map<number, Array<Record<string, unknown>>>();
  for (const v of variants) {
    const pid = Number(v['product_id']);
    const list = byProduct.get(pid) ?? [];
    list.push(v);
    byProduct.set(pid, list);
  }

  return rows.map((r) => ({
    ...r,
    pour_variants: byProduct.get(Number(r['id'])) ?? [],
  }));
}

function fetchSingleProductEnriched(productId: number): Record<string, unknown> | undefined {
  const row = db
    .prepare(
      `SELECT p.*, c.name AS category_name, i.sealed_quantity, i.opened_bottles_count, i.remaining_volume_ml, i.unit_quantity
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventories i ON i.product_id = p.id
       WHERE p.id = ?`
    )
    .get(productId);
  if (!row) return undefined;
  return attachPourVariants([row])[0];
}

function ensureUniqueSku(
  ownerId: 'ADMIN_1' | 'ADMIN_2',
  requestedSku: string | undefined,
  excludeProductId?: number
): string {
  const trimmed = (requestedSku ?? '').trim();
  if (trimmed) {
    const conflict = excludeProductId
      ? db
          .prepare(`SELECT id FROM products WHERE owner_id = ? AND lower(sku) = lower(?) AND id != ?`)
          .get(ownerId, trimmed, excludeProductId)
      : db.prepare(`SELECT id FROM products WHERE owner_id = ? AND lower(sku) = lower(?)`).get(ownerId, trimmed);
    if (conflict) {
      throw new Error(`SKU "${trimmed}" is already assigned to another product in your inventory.`);
    }
    return trimmed.slice(0, 64);
  }

  const prefix = ownerId === 'ADMIN_1' ? 'A1' : 'A2';
  for (let i = 0; i < 6; i++) {
    const candidate = `${prefix}-${Date.now().toString(36).toUpperCase().slice(-5)}-${crypto
      .randomBytes(1)
      .toString('hex')
      .toUpperCase()}`;
    const conflict = db
      .prepare(`SELECT id FROM products WHERE owner_id = ? AND lower(sku) = lower(?)`)
      .get(ownerId, candidate);
    if (!conflict) return candidate;
  }
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function parseCsvLines(csvText: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let current: string[] = [];
  let field = '';
  let inQuotes = false;

  const clean = csvText.replace(/^\uFEFF/, '');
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
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = (cols[idx] ?? '').trim();
    });
    return obj;
  });
}

function parsePourVariantsString(raw: string): PourVariantInput[] {
  if (!raw.trim()) return [];
  return raw
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const bits = part.split(':').map((s) => s.trim());
      if (bits.length >= 3) {
        return {
          label: bits[0],
          volumeMl: Number(bits[1]),
          sellingPrice: Number(bits[2]),
        };
      }
      if (bits.length === 2) {
        return {
          volumeMl: Number(bits[0]),
          sellingPrice: Number(bits[1]),
        };
      }
      return {};
    })
    .filter((v) => Number(v.volumeMl ?? 0) > 0);
}

inventoryRouter.post('/upload-image', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const body = req.body as { dataUrl?: string };
  const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl.trim() : '';
  const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) {
    res.status(400).json({ error: 'Please upload a valid PNG, JPEG, WEBP, or GIF image.' });
    return;
  }

  const ext = match[1] === 'jpeg' ? 'jpg' : match[1]!;
  const buffer = Buffer.from(match[2]!, 'base64');
  if (buffer.length === 0 || buffer.length > 2.5 * 1024 * 1024) {
    res.status(400).json({ error: 'Image file must be under 2.5 MB.' });
    return;
  }

  const uploadDir = path.join(dataDir, 'uploads', 'products');
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }

  const filename = `prod-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(uploadDir, filename), buffer);

  res.status(201).json({ imageUrl: `/api/uploads/products/${filename}` });
});

inventoryRouter.get('/categories', requireAuth, (_req, res) => {
  const rows = db.prepare(`SELECT id, name, sort_order FROM categories ORDER BY sort_order ASC, name ASC`).all();
  res.json({ categories: rows });
});

inventoryRouter.post('/categories', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const body = req.body as { name?: string };
  const name = body.name?.trim();
  if (!name) {
    res.status(400).json({ error: 'Category name is required.' });
    return;
  }
  try {
    const resIns = db.prepare(`INSERT INTO categories (name, sort_order) VALUES (?, 50)`).run(name);
    const id = Number(resIns.lastInsertRowid);
    recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'CATEGORY_CREATED',
      entityType: 'categories',
      recordId: id,
      newValue: { name },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });
    res.status(201).json({ category: { id, name, sort_order: 50 } });
  } catch {
    res.status(409).json({ error: 'Category already exists.' });
  }
});

// Shared-access inventory listing: both admins can inspect all products or filter by owner (ADMIN_1 / ADMIN_2)
inventoryRouter.get('/products', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const ownerFilter =
    req.query['owner'] === 'ADMIN_1' || req.query['owner'] === 'ADMIN_2' ? req.query['owner'] : 'ALL';
  const includeArchived = req.query['archived'] === 'true' ? 1 : 0;

  const rows = db
    .prepare(
      `SELECT
        p.*,
        c.name AS category_name,
        COALESCE(i.sealed_quantity, 0) AS sealed_quantity,
        COALESCE(i.opened_bottles_count, 0) AS opened_bottles_count,
        COALESCE(i.remaining_volume_ml, 0) AS remaining_volume_ml,
        COALESCE(i.unit_quantity, 0) AS unit_quantity
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN inventories i ON i.product_id = p.id
      WHERE (? = 'ALL' OR p.owner_id = ?) AND (? = 1 OR p.is_archived = 0)
      ORDER BY p.name ASC`
    )
    .all(ownerFilter, ownerFilter, includeArchived);

  res.json({ ownerId: ownerFilter, products: attachPourVariants(rows) });
});

inventoryRouter.post('/products', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const body = req.body as {
    ownerId?: 'ADMIN_1' | 'ADMIN_2';
    name?: string;
    sku?: string;
    categoryId?: number | null;
    unitType?: 'BOTTLE' | 'CAN_UNIT' | 'DRUM';
    bottleSizeMl?: number;
    shotSizeMl?: number;
    isLiquor?: boolean;
    allowShotSales?: boolean;
    purchasePrice?: number;
    buyingPricePerMl?: number;
    sellingPrice?: number;
    shotSellingPrice?: number;
    lowStockThreshold?: number;
    initialQuantity?: number;
    initialDrumMl?: number;
    supplierName?: string;
    referenceNote?: string;
    imageUrl?: string | null;
    pourVariants?: PourVariantInput[];
  };

  const ownerId: 'ADMIN_1' | 'ADMIN_2' =
    body.ownerId === 'ADMIN_2' ? 'ADMIN_2' : body.ownerId === 'ADMIN_1' ? 'ADMIN_1' : req.user!.ownerScope!;

  const name = body.name?.trim();
  if (!name) {
    res.status(400).json({ error: 'Product name is required.' });
    return;
  }

  const unitType: 'BOTTLE' | 'CAN_UNIT' | 'DRUM' =
    body.unitType === 'DRUM' ? 'DRUM' : body.unitType === 'CAN_UNIT' ? 'CAN_UNIT' : 'BOTTLE';
  const defaultCap = unitType === 'DRUM' ? 5000 : unitType === 'CAN_UNIT' ? 330 : 750;
  const bottleSizeMl = Math.max(1, Math.round(Number(body.bottleSizeMl || defaultCap)));

  let buyingPricePerMl = Math.max(0, round4(Number(body.buyingPricePerMl ?? 0)));
  let purchasePrice = Math.max(0, round2(Number(body.purchasePrice ?? 0)));
  if (unitType === 'DRUM') {
    if (buyingPricePerMl > 0 && purchasePrice <= 0) {
      purchasePrice = round2(buyingPricePerMl * bottleSizeMl);
    } else if (purchasePrice > 0 && buyingPricePerMl <= 0 && bottleSizeMl > 0) {
      buyingPricePerMl = round4(purchasePrice / bottleSizeMl);
    }
  }

  const sellingPrice = Math.max(0, round2(Number(body.sellingPrice ?? 0)));
  const allowShotSales = (unitType === 'BOTTLE' || unitType === 'DRUM') && Boolean(body.allowShotSales);

  const normalizedVariants = normalizePourVariantsInput(
    body.pourVariants,
    allowShotSales,
    Math.max(0, Math.round(Number(body.shotSizeMl ?? 30))),
    Math.max(0, Number(body.shotSellingPrice ?? 0))
  );

  if (allowShotSales && normalizedVariants.length === 0) {
    res.status(400).json({ error: 'Add at least one valid pour variant (volume & selling price).' });
    return;
  }

  const primaryVariant = normalizedVariants[0];
  const shotSizeMl = primaryVariant ? primaryVariant.volumeMl : 0;
  const shotSellingPrice = primaryVariant ? primaryVariant.sellingPrice : 0;
  const lowStockThreshold = Math.max(0, Math.round(Number(body.lowStockThreshold ?? 5)));
  const initialQty = Math.max(0, Math.round(Number(body.initialQuantity ?? 0)));
  const initialDrumMl = unitType === 'DRUM' ? Math.max(0, Math.round(Number(body.initialDrumMl ?? 0))) : 0;
  const imageUrl = sanitizeProductImageUrl(body.imageUrl);

  const hasValidPourPrice = normalizedVariants.some((v) => v.sellingPrice > 0);
  if (sellingPrice <= 0 && (!allowShotSales || !hasValidPourPrice)) {
    res.status(400).json({ error: 'Provide a positive selling price for the container or at least one pour variant.' });
    return;
  }

  try {
    const created = withTransaction(() => {
      const sku = ensureUniqueSku(ownerId, body.sku);

      const prodRes = db
        .prepare(
          `INSERT INTO products (
            owner_id, category_id, name, sku, unit_type, bottle_size_ml, shot_size_ml,
            is_liquor, allow_shot_sales, purchase_price, buying_price_per_ml, selling_price, shot_selling_price,
            low_stock_threshold, image_url, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          ownerId,
          body.categoryId ?? null,
          name,
          sku,
          unitType,
          bottleSizeMl,
          shotSizeMl,
          body.isLiquor === false ? 0 : 1,
          allowShotSales ? 1 : 0,
          purchasePrice,
          buyingPricePerMl,
          sellingPrice,
          shotSellingPrice,
          lowStockThreshold,
          imageUrl,
          req.user!.id
        );
      const productId = Number(prodRes.lastInsertRowid);

      syncPourVariants(productId, ownerId, normalizedVariants);

      if (unitType === 'BOTTLE' || unitType === 'DRUM') {
        db.prepare(
          `INSERT INTO inventories (product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity)
           VALUES (?, ?, ?, ?, ?, 0)`
        ).run(productId, ownerId, initialQty, initialDrumMl > 0 ? 1 : 0, initialDrumMl);
      } else {
        db.prepare(
          `INSERT INTO inventories (product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity)
           VALUES (?, ?, 0, 0, 0, ?)`
        ).run(productId, ownerId, initialQty);
      }

      if (initialQty > 0) {
        const batchCost = round2(purchasePrice * initialQty);
        const batchRes = db
          .prepare(
            `INSERT INTO stock_batches (
              product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
              supplier_name, reference_note, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            productId,
            ownerId,
            initialQty,
            purchasePrice,
            batchCost,
            body.supplierName?.trim() || 'Opening Stock',
            body.referenceNote?.trim() || 'Initial Product Stock',
            req.user!.id
          );
        const batchId = Number(batchRes.lastInsertRowid);

        if (unitType === 'BOTTLE' || unitType === 'DRUM') {
          for (let i = 1; i <= initialQty; i++) {
            db.prepare(
              `INSERT INTO bottles (product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status)
               VALUES (?, ?, ?, ?, ?, ?, 'SEALED')`
            ).run(
              productId,
              ownerId,
              batchId,
              `${sku}-B${batchId}-${String(i).padStart(3, '0')}`,
              bottleSizeMl,
              bottleSizeMl
            );
          }
        }

        db.prepare(
          `INSERT INTO stock_movements (
            product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
          ) VALUES (?, ?, 'PURCHASE', ?, ?, ?, ?, ?, ?)`
        ).run(
          productId,
          ownerId,
          initialQty,
          unitType === 'BOTTLE' || unitType === 'DRUM' ? initialQty * bottleSizeMl : 0,
          batchCost,
          body.referenceNote?.trim() || 'Initial stock on product registration',
          String(batchId),
          req.user!.id
        );
      }

      if (unitType === 'DRUM' && initialDrumMl > 0) {
        const openDrumCost = round2(buyingPricePerMl * initialDrumMl);
        const openBatchRes = db
          .prepare(
            `INSERT INTO stock_batches (
              product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
              supplier_name, reference_note, created_by
            ) VALUES (?, ?, 1, ?, ?, ?, ?, ?)`
          )
          .run(
            productId,
            ownerId,
            openDrumCost,
            openDrumCost,
            body.supplierName?.trim() || 'Opening Drum Volume',
            body.referenceNote?.trim() || `Initial Tapped Drum (${initialDrumMl}ml)`,
            req.user!.id
          );
        const openBatchId = Number(openBatchRes.lastInsertRowid);
        const capMl = Math.max(bottleSizeMl, initialDrumMl);
        const bottleRes = db
          .prepare(
            `INSERT INTO bottles (
              product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status, opened_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'OPENED', datetime('now'))`
          )
          .run(productId, ownerId, openBatchId, `${sku}-DRUM-OPEN`, capMl, initialDrumMl);
        const openBottleId = Number(bottleRes.lastInsertRowid);

        db.prepare(
          `INSERT INTO stock_movements (
            product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml,
            actual_value, reason, reference_id, created_by
          ) VALUES (?, ?, ?, 'PURCHASE', 0, ?, ?, ?, ?, ?)`
        ).run(
          productId,
          ownerId,
          openBottleId,
          initialDrumMl,
          openDrumCost,
          `Initial open drum volume (${initialDrumMl}ml)`,
          String(openBatchId),
          req.user!.id
        );
      }

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'PRODUCT_CREATED',
        entityType: 'products',
        recordId: productId,
        newValue: {
          name,
          sku,
          ownerId,
          unitType,
          bottleSizeMl,
          purchasePrice,
          buyingPricePerMl,
          sellingPrice,
          initialQty,
          initialDrumMl,
          pourVariants: normalizedVariants,
        },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return productId;
    });

    res.status(201).json({ product: fetchSingleProductEnriched(created) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create product.';
    res.status(message.includes('SKU') ? 409 : 400).json({ error: message });
  }
});

// Edit product metadata ONLY — NEVER silently modifies stock quantities!
inventoryRouter.put('/products/:id', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const productId = Number(req.params['id']);
  const existing = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
  if (!existing) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }

  const body = req.body as {
    ownerId?: 'ADMIN_1' | 'ADMIN_2';
    name?: string;
    sku?: string;
    categoryId?: number | null;
    bottleSizeMl?: number;
    shotSizeMl?: number;
    allowShotSales?: boolean;
    purchasePrice?: number;
    buyingPricePerMl?: number;
    sellingPrice?: number;
    shotSellingPrice?: number;
    lowStockThreshold?: number;
    isArchived?: boolean;
    imageUrl?: string | null;
    pourVariants?: PourVariantInput[];
  };

  const ownerId: 'ADMIN_1' | 'ADMIN_2' =
    body.ownerId === 'ADMIN_2'
      ? 'ADMIN_2'
      : body.ownerId === 'ADMIN_1'
        ? 'ADMIN_1'
        : (String(existing['owner_id']) as 'ADMIN_1' | 'ADMIN_2');

  const unitType = String(existing['unit_type']) as 'BOTTLE' | 'CAN_UNIT' | 'DRUM';
  const name = body.name?.trim() || String(existing['name']);
  const categoryId = body.categoryId !== undefined ? body.categoryId : (existing['category_id'] as number | null);
  const bottleSizeMl =
    body.bottleSizeMl !== undefined
      ? Math.max(1, Math.round(Number(body.bottleSizeMl)))
      : Number(existing['bottle_size_ml']);

  let buyingPricePerMl =
    body.buyingPricePerMl !== undefined
      ? Math.max(0, round4(Number(body.buyingPricePerMl)))
      : Number(existing['buying_price_per_ml'] ?? 0);
  let purchasePrice =
    body.purchasePrice !== undefined
      ? Math.max(0, round2(Number(body.purchasePrice)))
      : Number(existing['purchase_price']);

  if (unitType === 'DRUM') {
    if (body.buyingPricePerMl !== undefined && body.purchasePrice === undefined) {
      purchasePrice = round2(buyingPricePerMl * bottleSizeMl);
    } else if (body.purchasePrice !== undefined && body.buyingPricePerMl === undefined && bottleSizeMl > 0) {
      buyingPricePerMl = round4(purchasePrice / bottleSizeMl);
    }
  }

  const sellingPrice =
    body.sellingPrice !== undefined
      ? Math.max(0, round2(Number(body.sellingPrice)))
      : Number(existing['selling_price']);
  const allowShotSales =
    unitType === 'CAN_UNIT'
      ? false
      : body.allowShotSales !== undefined
        ? Boolean(body.allowShotSales)
        : Number(existing['allow_shot_sales']) === 1;

  const existingVariants = db
    .prepare(`SELECT label, volume_ml, selling_price FROM product_pour_variants WHERE product_id = ? ORDER BY sort_order ASC, id ASC`)
    .all(productId)
    .map((v) => ({
      label: String(v['label']),
      volumeMl: Number(v['volume_ml']),
      sellingPrice: Number(v['selling_price']),
    }));

  const normalizedVariants =
    body.pourVariants !== undefined || body.allowShotSales !== undefined || body.shotSizeMl !== undefined || body.shotSellingPrice !== undefined
      ? normalizePourVariantsInput(
          body.pourVariants ?? (body.shotSizeMl === undefined && body.shotSellingPrice === undefined ? existingVariants : undefined),
          allowShotSales,
          body.shotSizeMl !== undefined ? Math.max(0, Math.round(body.shotSizeMl)) : Number(existing['shot_size_ml']),
          body.shotSellingPrice !== undefined
            ? Math.max(0, Number(body.shotSellingPrice))
            : Number(existing['shot_selling_price'])
        )
      : normalizePourVariantsInput(
          existingVariants,
          allowShotSales,
          Number(existing['shot_size_ml']),
          Number(existing['shot_selling_price'])
        );

  const primaryVariant = normalizedVariants[0];
  const shotSizeMl = primaryVariant ? primaryVariant.volumeMl : 0;
  const shotSellingPrice = primaryVariant ? primaryVariant.sellingPrice : 0;

  const lowStockThreshold =
    body.lowStockThreshold !== undefined
      ? Math.max(0, Math.round(body.lowStockThreshold))
      : Number(existing['low_stock_threshold']);
  const isArchived =
    body.isArchived !== undefined ? (body.isArchived ? 1 : 0) : Number(existing['is_archived']);
  const imageUrl =
    body.imageUrl !== undefined
      ? sanitizeProductImageUrl(body.imageUrl)
      : (existing['image_url'] as string | null);

  try {
    withTransaction(() => {
      const nextSku =
        body.sku !== undefined
          ? ensureUniqueSku(ownerId, body.sku, productId)
          : (existing['sku'] as string | null);

      db.prepare(
        `UPDATE products SET
          owner_id = ?, name = ?, sku = ?, category_id = ?, bottle_size_ml = ?, shot_size_ml = ?, allow_shot_sales = ?,
          purchase_price = ?, buying_price_per_ml = ?, selling_price = ?, shot_selling_price = ?, low_stock_threshold = ?,
          image_url = ?, is_archived = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        ownerId,
        name,
        nextSku,
        categoryId,
        bottleSizeMl,
        shotSizeMl,
        allowShotSales ? 1 : 0,
        purchasePrice,
        buyingPricePerMl,
        sellingPrice,
        shotSellingPrice,
        lowStockThreshold,
        imageUrl,
        isArchived,
        productId
      );

      if (ownerId !== String(existing['owner_id'])) {
        db.prepare(`UPDATE inventories SET owner_id = ?, updated_at = datetime('now') WHERE product_id = ?`).run(
          ownerId,
          productId
        );
        db.prepare(`UPDATE bottles SET owner_id = ? WHERE product_id = ?`).run(ownerId, productId);
      }

      syncPourVariants(productId, ownerId, normalizedVariants);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: isArchived !== Number(existing['is_archived']) ? 'PRODUCT_ARCHIVE_TOGGLED' : 'PRODUCT_UPDATED',
        entityType: 'products',
        recordId: productId,
        previousValue: {
          name: existing['name'],
          sku: existing['sku'],
          purchasePrice: existing['purchase_price'],
          buyingPricePerMl: existing['buying_price_per_ml'],
          sellingPrice: existing['selling_price'],
          shotSellingPrice: existing['shot_selling_price'],
          isArchived: existing['is_archived'],
        },
        newValue: {
          name,
          sku: nextSku,
          purchasePrice,
          buyingPricePerMl,
          sellingPrice,
          shotSellingPrice,
          isArchived,
          pourVariants: normalizedVariants,
        },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });
    });

    res.json({ product: fetchSingleProductEnriched(productId) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to update product.';
    res.status(message.includes('SKU') ? 409 : 400).json({ error: message });
  }
});

// Safe Delete: allowed only when product has zero sales or waiter issuance history
inventoryRouter.delete('/products/:id', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const productId = Number(req.params['id']);
  const existing = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
  if (!existing) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }
  const ownerId = String(existing['owner_id']) as 'ADMIN_1' | 'ADMIN_2';

  const saleRef = db.prepare(`SELECT COUNT(*) AS cnt FROM sale_items WHERE product_id = ?`).get(productId);
  const waiterRef = db.prepare(`SELECT COUNT(*) AS cnt FROM waiter_issuance_items WHERE product_id = ?`).get(productId);
  const retRef = db.prepare(`SELECT COUNT(*) AS cnt FROM waiter_returns WHERE product_id = ?`).get(productId);
  const incRef = db.prepare(`SELECT COUNT(*) AS cnt FROM waiter_incidents WHERE product_id = ?`).get(productId);

  const historyCount =
    Number(saleRef?.['cnt'] ?? 0) +
    Number(waiterRef?.['cnt'] ?? 0) +
    Number(retRef?.['cnt'] ?? 0) +
    Number(incRef?.['cnt'] ?? 0);

  if (historyCount > 0) {
    res.status(409).json({
      error:
        'This product has sales or waiter issuance history and cannot be permanently deleted. Archive it instead to protect audit records.',
    });
    return;
  }

  withTransaction(() => {
    db.prepare(`DELETE FROM stock_movements WHERE product_id = ?`).run(productId);
    db.prepare(`DELETE FROM bottles WHERE product_id = ?`).run(productId);
    db.prepare(`DELETE FROM stock_batches WHERE product_id = ?`).run(productId);
    db.prepare(`DELETE FROM suspended_order_items WHERE product_id = ?`).run(productId);
    db.prepare(`DELETE FROM product_pour_variants WHERE product_id = ?`).run(productId);
    db.prepare(`DELETE FROM inventories WHERE product_id = ?`).run(productId);
    db.prepare(`DELETE FROM products WHERE id = ?`).run(productId);

    recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'PRODUCT_DELETED',
      entityType: 'products',
      recordId: productId,
      previousValue: {
        name: existing['name'],
        sku: existing['sku'],
        ownerId,
      },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });
  });

  res.json({ deleted: true, productId });
});

inventoryRouter.post('/products/:id/load-stock', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const productId = Number(req.params['id']);
  const body = req.body as {
    quantity?: number;
    volumeMlAdded?: number;
    unitPurchaseCost?: number;
    buyingPricePerMl?: number;
    supplierName?: string;
    referenceNote?: string;
    imageUrl?: string | null;
  };

  const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
  if (!product) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }
  const ownerId = String(product['owner_id']) as 'ADMIN_1' | 'ADMIN_2';

  const unitType = String(product['unit_type']);
  const bottleSizeMl = Number(product['bottle_size_ml']);
  const qty = Math.max(0, Math.round(Number(body.quantity ?? 0)));
  const volumeMlAdded = unitType === 'DRUM' ? Math.max(0, Math.round(Number(body.volumeMlAdded ?? 0))) : 0;

  if (qty <= 0 && volumeMlAdded <= 0) {
    res.status(400).json({ error: 'Provide a positive stock quantity or drum millilitre volume to load.' });
    return;
  }

  const supplierName = body.supplierName?.trim() || null;
  const referenceNote = body.referenceNote?.trim() || (volumeMlAdded > 0 ? 'Drum Volume Load' : 'Stock Load');

  withTransaction(() => {
    const sku = String(product['sku'] || `P${productId}`);

    if (qty > 0) {
      const unitCost =
        body.unitPurchaseCost !== undefined && Number(body.unitPurchaseCost) >= 0
          ? round2(Number(body.unitPurchaseCost))
          : Number(product['purchase_price']);
      const totalCost = round2(unitCost * qty);

      const batchRes = db
        .prepare(
          `INSERT INTO stock_batches (
            product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
            supplier_name, reference_note, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(productId, ownerId, qty, unitCost, totalCost, supplierName, referenceNote, req.user!.id);
      const batchId = Number(batchRes.lastInsertRowid);

      if (unitType === 'BOTTLE' || unitType === 'DRUM') {
        for (let i = 1; i <= qty; i++) {
          db.prepare(
            `INSERT INTO bottles (product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status)
             VALUES (?, ?, ?, ?, ?, ?, 'SEALED')`
          ).run(
            productId,
            ownerId,
            batchId,
            `${sku}-B${batchId}-${String(i).padStart(3, '0')}`,
            bottleSizeMl,
            bottleSizeMl
          );
        }
        db.prepare(
          `UPDATE inventories SET sealed_quantity = sealed_quantity + ?, updated_at = datetime('now') WHERE product_id = ?`
        ).run(qty, productId);
      } else {
        db.prepare(
          `UPDATE inventories SET unit_quantity = unit_quantity + ?, updated_at = datetime('now') WHERE product_id = ?`
        ).run(qty, productId);
      }

      if (body.unitPurchaseCost !== undefined && Number(body.unitPurchaseCost) >= 0) {
        const nextPerMl =
          unitType === 'DRUM' && bottleSizeMl > 0
            ? round4(unitCost / bottleSizeMl)
            : Number(product['buying_price_per_ml'] ?? 0);
        db.prepare(
          `UPDATE products SET purchase_price = ?, buying_price_per_ml = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(unitCost, nextPerMl, productId);
      }

      db.prepare(
        `INSERT INTO stock_movements (
          product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
        ) VALUES (?, ?, 'PURCHASE', ?, ?, ?, ?, ?, ?)`
      ).run(
        productId,
        ownerId,
        qty,
        unitType === 'BOTTLE' || unitType === 'DRUM' ? qty * bottleSizeMl : 0,
        totalCost,
        supplierName ? `${referenceNote} (${supplierName})` : referenceNote,
        String(batchId),
        req.user!.id
      );

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'STOCK_LOADED',
        entityType: 'stock_batches',
        recordId: batchId,
        newValue: { productId, productName: product['name'], qty, unitCost, totalCost, supplierName, referenceNote },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });
    }

    if (volumeMlAdded > 0 && unitType === 'DRUM') {
      const costPerMl =
        body.buyingPricePerMl !== undefined && Number(body.buyingPricePerMl) >= 0
          ? round4(Number(body.buyingPricePerMl))
          : Number(product['buying_price_per_ml'] ?? 0) ||
            (bottleSizeMl > 0 ? round4(Number(product['purchase_price']) / bottleSizeMl) : 0);
      const totalMlCost = round2(costPerMl * volumeMlAdded);

      const batchRes = db
        .prepare(
          `INSERT INTO stock_batches (
            product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
            supplier_name, reference_note, created_by
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?)`
        )
        .run(
          productId,
          ownerId,
          totalMlCost,
          totalMlCost,
          supplierName,
          `${referenceNote} (+${volumeMlAdded}ml)`,
          req.user!.id
        );
      const batchId = Number(batchRes.lastInsertRowid);

      const openDrum = db
        .prepare(`SELECT * FROM bottles WHERE product_id = ? AND status = 'OPENED' ORDER BY id ASC LIMIT 1`)
        .get(productId);
      let targetBottleId: number;
      if (openDrum) {
        targetBottleId = Number(openDrum['id']);
        const nextRem = Number(openDrum['remaining_ml']) + volumeMlAdded;
        const nextCap = Math.max(Number(openDrum['capacity_ml']), nextRem);
        db.prepare(`UPDATE bottles SET remaining_ml = ?, capacity_ml = ? WHERE id = ?`).run(
          nextRem,
          nextCap,
          targetBottleId
        );
      } else {
        const capMl = Math.max(bottleSizeMl, volumeMlAdded);
        const insBottle = db
          .prepare(
            `INSERT INTO bottles (
              product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status, opened_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'OPENED', datetime('now'))`
          )
          .run(productId, ownerId, batchId, `${sku}-DRUM-${batchId}`, capMl, volumeMlAdded);
        targetBottleId = Number(insBottle.lastInsertRowid);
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
        `UPDATE inventories
         SET sealed_quantity = ?, opened_bottles_count = ?, remaining_volume_ml = ?, updated_at = datetime('now')
         WHERE product_id = ?`
      ).run(
        Number(agg?.['sealed_cnt'] ?? 0),
        Number(agg?.['opened_cnt'] ?? 0),
        Number(agg?.['rem_ml'] ?? 0),
        productId
      );

      if (body.buyingPricePerMl !== undefined && Number(body.buyingPricePerMl) >= 0) {
        db.prepare(
          `UPDATE products SET buying_price_per_ml = ?, purchase_price = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(costPerMl, round2(costPerMl * bottleSizeMl), productId);
      }

      db.prepare(
        `INSERT INTO stock_movements (
          product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
        ) VALUES (?, ?, ?, 'PURCHASE', 0, ?, ?, ?, ?, ?)`
      ).run(
        productId,
        ownerId,
        targetBottleId,
        volumeMlAdded,
        totalMlCost,
        supplierName ? `${referenceNote} (+${volumeMlAdded}ml · ${supplierName})` : `${referenceNote} (+${volumeMlAdded}ml)`,
        String(batchId),
        req.user!.id
      );

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'DRUM_VOLUME_LOADED',
        entityType: 'stock_batches',
        recordId: batchId,
        newValue: { productId, productName: product['name'], volumeMlAdded, costPerMl, totalMlCost, supplierName },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });
    }

    if (body.imageUrl !== undefined) {
      const nextImg = sanitizeProductImageUrl(body.imageUrl);
      db.prepare(`UPDATE products SET image_url = ?, updated_at = datetime('now') WHERE id = ?`).run(nextImg, productId);
    }
  });

  res.json({ product: fetchSingleProductEnriched(productId) });
});

// Owner-distinguished CSV product import & SKU matching (updates matching SKU metadata WITHOUT overwriting stock!)
inventoryRouter.post('/import-csv', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const body = req.body as {
    ownerId?: 'ADMIN_1' | 'ADMIN_2';
    csvText?: string;
    rows?: Array<Record<string, unknown>>;
  };
  const defaultOwnerId: 'ADMIN_1' | 'ADMIN_2' =
    body.ownerId === 'ADMIN_2' ? 'ADMIN_2' : body.ownerId === 'ADMIN_1' ? 'ADMIN_1' : req.user!.ownerScope!;

  let rawRows: Array<Record<string, unknown>> = [];
  if (Array.isArray(body.rows)) {
    rawRows = body.rows;
  } else if (typeof body.csvText === 'string' && body.csvText.trim()) {
    rawRows = parseCsvLines(body.csvText);
  }

  if (rawRows.length === 0) {
    res.status(400).json({ error: 'No product rows found in CSV import.' });
    return;
  }

  let createdCount = 0;
  let updatedCount = 0;
  const errors: Array<{ row: number; sku?: string; name?: string; error: string }> = [];
  const importedIds: number[] = [];

  rawRows.forEach((raw, idx) => {
    const rowNum = idx + 1;
    const getStr = (...keys: string[]) => {
      for (const k of keys) {
        const val = raw[k];
        if (val !== undefined && val !== null && String(val).trim() !== '') return String(val).trim();
      }
      return '';
    };
    const getNum = (...keys: string[]) => {
      const s = getStr(...keys);
      if (!s) return undefined;
      const n = Number(s);
      return Number.isFinite(n) ? n : undefined;
    };

    const skuInput = getStr('sku');
    const nameInput = getStr('name', 'product_name');
    const categoryName = getStr('category', 'category_name');
    const ownerRaw = getStr('owner', 'owner_id', 'admin').toUpperCase();
    const rowOwnerId: 'ADMIN_1' | 'ADMIN_2' =
      ownerRaw === 'ADMIN_2' || ownerRaw === 'A2' || ownerRaw === '2'
        ? 'ADMIN_2'
        : ownerRaw === 'ADMIN_1' || ownerRaw === 'A1' || ownerRaw === '1'
          ? 'ADMIN_1'
          : defaultOwnerId;
    const unitTypeRaw = getStr('unit_type', 'unittype', 'type').toUpperCase();
    const unitType: 'BOTTLE' | 'CAN_UNIT' | 'DRUM' =
      unitTypeRaw === 'DRUM' ? 'DRUM' : unitTypeRaw === 'CAN_UNIT' || unitTypeRaw === 'UNIT' ? 'CAN_UNIT' : 'BOTTLE';

    try {
      withTransaction(() => {
        // Resolve or create category by name
        let categoryId: number | null = null;
        if (categoryName) {
          const existingCat = db
            .prepare(`SELECT id FROM categories WHERE lower(name) = lower(?)`)
            .get(categoryName);
          if (existingCat) {
            categoryId = Number(existingCat['id']);
          } else {
            const cIns = db.prepare(`INSERT INTO categories (name, sort_order) VALUES (?, 50)`).run(categoryName);
            categoryId = Number(cIns.lastInsertRowid);
          }
        }

        // Strict SKU match scoped to the target admin ownerId
        const existing = skuInput
          ? db.prepare(`SELECT * FROM products WHERE owner_id = ? AND lower(sku) = lower(?)`).get(rowOwnerId, skuInput)
          : undefined;

        const bottleSizeMl = Math.max(
          1,
          Math.round(
            getNum('bottle_size_ml', 'bottlesizeml', 'drum_capacity_ml', 'capacity_ml') ??
              (existing ? Number(existing['bottle_size_ml']) : unitType === 'DRUM' ? 5000 : unitType === 'CAN_UNIT' ? 330 : 750)
          )
        );
        let buyingPricePerMl = Math.max(
          0,
          round4(getNum('buying_price_per_ml', 'buyingpriceperml', 'cost_per_ml') ?? (existing ? Number(existing['buying_price_per_ml']) : 0))
        );
        let purchasePrice = Math.max(
          0,
          round2(getNum('buying_price', 'purchase_price', 'purchaseprice') ?? (existing ? Number(existing['purchase_price']) : 0))
        );
        if (unitType === 'DRUM') {
          if (buyingPricePerMl > 0 && purchasePrice <= 0) purchasePrice = round2(buyingPricePerMl * bottleSizeMl);
          else if (purchasePrice > 0 && buyingPricePerMl <= 0) buyingPricePerMl = round4(purchasePrice / bottleSizeMl);
        }

        const sellingPrice = Math.max(
          0,
          round2(getNum('selling_price', 'sellingprice') ?? (existing ? Number(existing['selling_price']) : 0))
        );
        const lowStockThreshold = Math.max(
          0,
          Math.round(
            getNum('low_stock_threshold', 'lowstockthreshold', 'threshold') ??
              (existing ? Number(existing['low_stock_threshold']) : 5)
          )
        );
        const pourVariantsRaw = getStr('pour_variants', 'pourvariants');
        const parsedVariants = pourVariantsRaw ? parsePourVariantsString(pourVariantsRaw) : [];
        const shotSizeMl = Math.max(0, Math.round(getNum('shot_size_ml', 'shotsizeml') ?? (existing ? Number(existing['shot_size_ml']) : 30)));
        const shotSellingPrice = Math.max(
          0,
          round2(getNum('shot_selling_price', 'shotsellingprice') ?? (existing ? Number(existing['shot_selling_price']) : 0))
        );
        const allowShotsFlag =
          unitType !== 'CAN_UNIT' &&
          (parsedVariants.length > 0 ||
            shotSellingPrice > 0 ||
            ['1', 'true', 'yes'].includes(getStr('allow_shot_sales', 'allowshotsales').toLowerCase()));

        if (existing) {
          const prodId = Number(existing['id']);
          const nextName = nameInput || String(existing['name']);
          const nextVariants =
            parsedVariants.length > 0 || allowShotsFlag
              ? normalizePourVariantsInput(
                  parsedVariants.length > 0 ? parsedVariants : undefined,
                  allowShotsFlag,
                  shotSizeMl,
                  shotSellingPrice
                )
              : [];

          db.prepare(
            `UPDATE products SET
              name = ?, category_id = COALESCE(?, category_id), bottle_size_ml = ?,
              purchase_price = ?, buying_price_per_ml = ?, selling_price = ?,
              low_stock_threshold = ?, allow_shot_sales = ?,
              shot_size_ml = ?, shot_selling_price = ?, updated_at = datetime('now')
             WHERE id = ? AND owner_id = ?`
          ).run(
            nextName,
            categoryId,
            bottleSizeMl,
            purchasePrice,
            buyingPricePerMl,
            sellingPrice,
            lowStockThreshold,
            nextVariants.length > 0 ? 1 : Number(existing['allow_shot_sales']),
            nextVariants[0]?.volumeMl ?? Number(existing['shot_size_ml']),
            nextVariants[0]?.sellingPrice ?? Number(existing['shot_selling_price']),
            prodId,
            rowOwnerId
          );

          if (nextVariants.length > 0) {
            syncPourVariants(prodId, rowOwnerId, nextVariants);
          }

          updatedCount += 1;
          importedIds.push(prodId);
          return;
        }

        if (!nameInput) {
          throw new Error('Product name is required for new CSV products.');
        }

        const nextVariants = normalizePourVariantsInput(
          parsedVariants.length > 0 ? parsedVariants : undefined,
          allowShotsFlag,
          shotSizeMl,
          shotSellingPrice
        );
        if (sellingPrice <= 0 && !nextVariants.some((v) => v.sellingPrice > 0)) {
          throw new Error('Selling price or pour variant selling price must be > 0.');
        }

        const sku = ensureUniqueSku(rowOwnerId, skuInput || undefined);
        const initialQty = Math.max(0, Math.round(getNum('initial_qty', 'initial_quantity', 'initialquantity', 'stock') ?? 0));
        const initialDrumMl =
          unitType === 'DRUM' ? Math.max(0, Math.round(getNum('initial_ml', 'initial_drum_ml', 'current_ml') ?? 0)) : 0;

        const prodRes = db
          .prepare(
            `INSERT INTO products (
              owner_id, category_id, name, sku, unit_type, bottle_size_ml, shot_size_ml,
              is_liquor, allow_shot_sales, purchase_price, buying_price_per_ml, selling_price, shot_selling_price,
              low_stock_threshold, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            rowOwnerId,
            categoryId,
            nameInput,
            sku,
            unitType,
            bottleSizeMl,
            nextVariants[0]?.volumeMl ?? 0,
            categoryName.toLowerCase().includes('soft') ? 0 : 1,
            nextVariants.length > 0 ? 1 : 0,
            purchasePrice,
            buyingPricePerMl,
            sellingPrice,
            nextVariants[0]?.sellingPrice ?? 0,
            lowStockThreshold,
            req.user!.id
          );
        const productId = Number(prodRes.lastInsertRowid);
        syncPourVariants(productId, rowOwnerId, nextVariants);

        if (unitType === 'BOTTLE' || unitType === 'DRUM') {
          db.prepare(
            `INSERT INTO inventories (product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity)
             VALUES (?, ?, ?, ?, ?, 0)`
          ).run(productId, rowOwnerId, initialQty, initialDrumMl > 0 ? 1 : 0, initialDrumMl);
        } else {
          db.prepare(
            `INSERT INTO inventories (product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity)
             VALUES (?, ?, 0, 0, 0, ?)`
          ).run(productId, rowOwnerId, initialQty);
        }

        if (initialQty > 0) {
          const totalCost = round2(purchasePrice * initialQty);
          const bRes = db
            .prepare(
              `INSERT INTO stock_batches (
                product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
                supplier_name, reference_note, created_by
              ) VALUES (?, ?, ?, ?, ?, 'CSV Import', 'Initial CSV Import Stock', ?)`
            )
            .run(productId, rowOwnerId, initialQty, purchasePrice, totalCost, req.user!.id);
          const batchId = Number(bRes.lastInsertRowid);
          if (unitType === 'BOTTLE' || unitType === 'DRUM') {
            for (let i = 1; i <= initialQty; i++) {
              db.prepare(
                `INSERT INTO bottles (product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status)
                 VALUES (?, ?, ?, ?, ?, ?, 'SEALED')`
              ).run(productId, rowOwnerId, batchId, `${sku}-B${batchId}-${String(i).padStart(3, '0')}`, bottleSizeMl, bottleSizeMl);
            }
          }
          db.prepare(
            `INSERT INTO stock_movements (
              product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
            ) VALUES (?, ?, 'PURCHASE', ?, ?, ?, 'Initial stock via CSV import', ?, ?)`
          ).run(
            productId,
            rowOwnerId,
            initialQty,
            unitType === 'BOTTLE' || unitType === 'DRUM' ? initialQty * bottleSizeMl : 0,
            totalCost,
            String(batchId),
            req.user!.id
          );
        }

        if (unitType === 'DRUM' && initialDrumMl > 0) {
          const openCost = round2(buyingPricePerMl * initialDrumMl);
          const bRes = db
            .prepare(
              `INSERT INTO stock_batches (
                product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
                supplier_name, reference_note, created_by
              ) VALUES (?, ?, 1, ?, ?, 'CSV Import', 'Initial Drum Volume (CSV)', ?)`
            )
            .run(productId, rowOwnerId, openCost, openCost, req.user!.id);
          const batchId = Number(bRes.lastInsertRowid);
          const bottleRes = db
            .prepare(
              `INSERT INTO bottles (product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status, opened_at)
               VALUES (?, ?, ?, ?, ?, ?, 'OPENED', datetime('now'))`
            )
            .run(productId, rowOwnerId, batchId, `${sku}-DRUM-OPEN`, Math.max(bottleSizeMl, initialDrumMl), initialDrumMl);
          db.prepare(
            `INSERT INTO stock_movements (
              product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
            ) VALUES (?, ?, ?, 'PURCHASE', 0, ?, ?, 'Initial open drum ml via CSV import', ?, ?)`
          ).run(productId, rowOwnerId, Number(bottleRes.lastInsertRowid), initialDrumMl, openCost, String(batchId), req.user!.id);
        }

        createdCount += 1;
        importedIds.push(productId);
      });
    } catch (err) {
      errors.push({
        row: rowNum,
        sku: skuInput || undefined,
        name: nameInput || undefined,
        error: err instanceof Error ? err.message : 'Row import failed.',
      });
    }
  });

  recordAudit({
    userId: req.user!.id,
    usernameSnapshot: req.user!.username,
    roleSnapshot: req.user!.roleCode,
    action: 'PRODUCTS_CSV_IMPORTED',
    entityType: 'products',
    newValue: { defaultOwnerId, createdCount, updatedCount, errorCount: errors.length },
    ipAddress: req.ip ?? null,
    deviceId: req.deviceId ?? null,
  });

  res.json({
    createdCount,
    updatedCount,
    errors,
    importedCount: createdCount + updatedCount,
  });
});

inventoryRouter.get('/products/:id/bottles', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const productId = Number(req.params['id']);
  const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
  if (!product) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }
  const bottles = db
    .prepare(
      `SELECT * FROM bottles
       WHERE product_id = ?
       ORDER BY CASE status WHEN 'OPENED' THEN 0 WHEN 'SEALED' THEN 1 ELSE 2 END, id ASC`
    )
    .all(productId);
  res.json({ bottles });
});

inventoryRouter.post('/products/:id/open-bottle', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const productId = Number(req.params['id']);
  const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
  if (!product) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }
  const ownerId = String(product['owner_id']) as 'ADMIN_1' | 'ADMIN_2';

  const opened = withTransaction(() => {
    const sealed = db
      .prepare(`SELECT * FROM bottles WHERE product_id = ? AND status = 'SEALED' ORDER BY id ASC LIMIT 1`)
      .get(productId);
    if (!sealed) return null;

    const bottleId = Number(sealed['id']);
    const capacityMl = Number(sealed['capacity_ml']);
    db.prepare(`UPDATE bottles SET status = 'OPENED', opened_at = datetime('now') WHERE id = ?`).run(bottleId);

    db.prepare(
      `UPDATE inventories SET
        sealed_quantity = MAX(0, sealed_quantity - 1),
        opened_bottles_count = opened_bottles_count + 1,
        remaining_volume_ml = remaining_volume_ml + ?,
        updated_at = datetime('now')
       WHERE product_id = ?`
    ).run(capacityMl, productId);

    db.prepare(
      `INSERT INTO stock_movements (
        product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, created_by
      ) VALUES (?, ?, ?, 'OPEN_BOTTLE', -1, ?, 'Bottle opened for pour/shot sales', ?)`
    ).run(productId, ownerId, bottleId, capacityMl, req.user!.id);

    recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'BOTTLE_OPENED',
      entityType: 'bottles',
      recordId: bottleId,
      newValue: { productId, bottleCode: sealed['bottle_code'], capacityMl },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });

    return bottleId;
  });

  if (!opened) {
    res.status(400).json({ error: 'No sealed containers available to open.' });
    return;
  }

  res.json({ openedBottleId: opened });
});

inventoryRouter.post('/products/:id/reconcile', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const productId = Number(req.params['id']);
  const body = req.body as {
    targetType?: 'UNIT_OR_SEALED' | 'OPENED_BOTTLE_ML';
    bottleId?: number;
    actualValue?: number;
    reason?: string;
  };

  if (body.actualValue === undefined || body.actualValue < 0 || !body.reason?.trim()) {
    res.status(400).json({ error: 'Actual physical count and reconciliation reason are required.' });
    return;
  }

  const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
  if (!product) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }
  const ownerId = String(product['owner_id']) as 'ADMIN_1' | 'ADMIN_2';

  const actualVal = Math.round(Number(body.actualValue));
  const reason = body.reason.trim();

  const result = withTransaction(() => {
    if (body.targetType === 'OPENED_BOTTLE_ML' && body.bottleId) {
      const bottle = db.prepare(`SELECT * FROM bottles WHERE id = ? AND product_id = ?`).get(body.bottleId, productId);
      if (!bottle) return { error: 'Container not found.' };
      if (String(bottle['status']) !== 'OPENED') {
        return { error: 'Only OPENED containers can have remaining volume reconciled.' };
      }
      const capacity = Number(bottle['capacity_ml']);
      const clampedActual = Math.min(capacity, Math.max(0, actualVal));
      const expected = Number(bottle['remaining_ml']);
      const diff = clampedActual - expected;
      const newStatus = clampedActual === 0 ? 'EMPTY' : 'OPENED';

      db.prepare(
        `UPDATE bottles SET remaining_ml = ?, status = ?, emptied_at = CASE WHEN ? = 'EMPTY' THEN datetime('now') ELSE NULL END WHERE id = ?`
      ).run(clampedActual, newStatus, newStatus, body.bottleId);

      const agg = db
        .prepare(
          `SELECT
            SUM(CASE WHEN status = 'OPENED' THEN 1 ELSE 0 END) AS opened_cnt,
            COALESCE(SUM(CASE WHEN status = 'OPENED' THEN remaining_ml ELSE 0 END), 0) AS rem_ml
           FROM bottles WHERE product_id = ?`
        )
        .get(productId);

      db.prepare(
        `UPDATE inventories SET opened_bottles_count = ?, remaining_volume_ml = ?, updated_at = datetime('now') WHERE product_id = ?`
      ).run(Number(agg?.['opened_cnt'] ?? 0), Number(agg?.['rem_ml'] ?? 0), productId);

      db.prepare(
        `INSERT INTO stock_movements (
          product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml,
          expected_value, actual_value, reason, created_by
        ) VALUES (?, ?, ?, 'RECONCILIATION', 0, ?, ?, ?, ?, ?)`
      ).run(productId, ownerId, body.bottleId, diff, expected, clampedActual, reason, req.user!.id);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'BOTTLE_VOLUME_RECONCILED',
        entityType: 'bottles',
        recordId: body.bottleId,
        previousValue: { remainingMl: expected },
        newValue: { remainingMl: clampedActual, difference: diff, reason },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return { expected, actual: clampedActual, difference: diff };
    }

    const inv = db.prepare(`SELECT * FROM inventories WHERE product_id = ?`).get(productId);
    const unitType = String(product['unit_type']);
    if (unitType === 'BOTTLE' || unitType === 'DRUM') {
      const expected = Number(inv?.['sealed_quantity'] ?? 0);
      const diff = actualVal - expected;
      if (diff > 0) {
        const sku = String(product['sku'] || `P${productId}`);
        for (let i = 1; i <= diff; i++) {
          db.prepare(
            `INSERT INTO bottles (product_id, owner_id, bottle_code, capacity_ml, remaining_ml, status)
             VALUES (?, ?, ?, ?, ?, 'SEALED')`
          ).run(
            productId,
            ownerId,
            `${sku}-REC-${Date.now().toString(36).slice(-4)}-${i}`,
            Number(product['bottle_size_ml']),
            Number(product['bottle_size_ml'])
          );
        }
      } else if (diff < 0) {
        const toRemove = Math.abs(diff);
        const sealedRows = db
          .prepare(`SELECT id FROM bottles WHERE product_id = ? AND status = 'SEALED' ORDER BY id DESC LIMIT ?`)
          .all(productId, toRemove);
        for (const b of sealedRows) {
          db.prepare(
            `UPDATE bottles SET status = 'EMPTY', remaining_ml = 0, emptied_at = datetime('now') WHERE id = ?`
          ).run(Number(b['id']));
        }
      }
      db.prepare(`UPDATE inventories SET sealed_quantity = ?, updated_at = datetime('now') WHERE product_id = ?`).run(
        actualVal,
        productId
      );
      db.prepare(
        `INSERT INTO stock_movements (
          product_id, owner_id, movement_type, quantity_delta, volume_delta_ml,
          expected_value, actual_value, reason, created_by
        ) VALUES (?, ?, 'RECONCILIATION', ?, ?, ?, ?, ?, ?)`
      ).run(productId, ownerId, diff, diff * Number(product['bottle_size_ml']), expected, actualVal, reason, req.user!.id);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'STOCK_RECONCILED',
        entityType: 'inventories',
        recordId: productId,
        previousValue: { sealedQuantity: expected },
        newValue: { sealedQuantity: actualVal, difference: diff, reason },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return { expected, actual: actualVal, difference: diff };
    }

    const expected = Number(inv?.['unit_quantity'] ?? 0);
    const diff = actualVal - expected;
    db.prepare(`UPDATE inventories SET unit_quantity = ?, updated_at = datetime('now') WHERE product_id = ?`).run(
      actualVal,
      productId
    );
    db.prepare(
      `INSERT INTO stock_movements (
        product_id, owner_id, movement_type, quantity_delta, volume_delta_ml,
        expected_value, actual_value, reason, created_by
      ) VALUES (?, ?, 'RECONCILIATION', ?, 0, ?, ?, ?, ?)`
    ).run(productId, ownerId, diff, expected, actualVal, reason, req.user!.id);

    recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'STOCK_RECONCILED',
      entityType: 'inventories',
      recordId: productId,
      previousValue: { unitQuantity: expected },
      newValue: { unitQuantity: actualVal, difference: diff, reason },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });

    return { expected, actual: actualVal, difference: diff };
  });

  if ('error' in result) {
    res.status(400).json({ error: result.error });
    return;
  }

  res.json({ reconciliation: result });
});

inventoryRouter.get('/movements', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const ownerFilter =
    req.query['owner'] === 'ADMIN_1' || req.query['owner'] === 'ADMIN_2' ? req.query['owner'] : 'ALL';
  const productId = req.query['productId'] ? Number(req.query['productId']) : null;
  const rows = db
    .prepare(
      `SELECT m.*, p.name AS product_name, p.sku, p.unit_type, b.bottle_code,
              pr.full_name AS actor_name, sb.supplier_name, sb.total_cost AS batch_total_cost, sb.reference_note AS batch_note
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       LEFT JOIN bottles b ON b.id = m.bottle_id
       LEFT JOIN profiles pr ON pr.id = m.created_by
       LEFT JOIN stock_batches sb ON m.movement_type = 'PURCHASE' AND sb.id = CAST(m.reference_id AS INTEGER)
       WHERE (? = 'ALL' OR m.owner_id = ?)
         AND (? IS NULL OR m.product_id = ?)
       ORDER BY m.id DESC
       LIMIT 150`
    )
    .all(ownerFilter, ownerFilter, productId, productId);
  res.json({ movements: rows });
});
