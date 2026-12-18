import crypto from 'node:crypto';
import { Router } from 'express';
import { insertAndGetId, isUniqueViolation, query, queryAll, queryOne, withTransaction } from '../db.ts';
import { requireAdmin, requireAuth, type AuthRequest } from '../auth.ts';
import { recordAudit } from '../audit.ts';
import { asyncHandler } from '../http.ts';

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

const MAX_DATA_URL_LENGTH = 3_600_000; // ~2.5 MB decoded image

function sanitizeProductImageUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\/api\/uploads\/products\/[a-zA-Z0-9._-]+$/.test(trimmed)) return trimmed;
  if (
    trimmed.length <= MAX_DATA_URL_LENGTH &&
    /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(trimmed)
  ) {
    return trimmed;
  }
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

async function tryUploadToSupabaseStorage(
  buffer: Buffer,
  contentType: string,
  ext: string
): Promise<string | null> {
  const supabaseUrl = process.env['SUPABASE_URL']?.trim().replace(/\/+$/, '');
  const serviceKey = process.env['SUPABASE_SERVICE_ROLE_KEY']?.trim();
  if (!supabaseUrl || !serviceKey) return null;

  const bucket = process.env['SUPABASE_STORAGE_BUCKET']?.trim() || 'product-images';
  const objectPath = `products/prod-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  const uploadUrl = `${supabaseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${objectPath}`;

  const response = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${serviceKey}`,
      apikey: serviceKey,
      'Content-Type': contentType,
      'x-upsert': 'true',
    },
    body: new Uint8Array(buffer),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Supabase Storage upload failed (${response.status}): ${detail || response.statusText}`);
  }

  return `${supabaseUrl}/storage/v1/object/public/${encodeURIComponent(bucket)}/${objectPath}`;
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

async function syncPourVariants(
  productId: number,
  ownerId: 'ADMIN_1' | 'ADMIN_2',
  variants: NormalizedPourVariant[]
): Promise<void> {
  await query(`DELETE FROM product_pour_variants WHERE product_id = $1`, [productId]);
  for (let idx = 0; idx < variants.length; idx++) {
    const v = variants[idx]!;
    await query(
      `INSERT INTO product_pour_variants (
        product_id, owner_id, label, volume_ml, selling_price, is_active, sort_order
      ) VALUES ($1, $2, $3, $4, $5, 1, $6)`,
      [productId, ownerId, v.label, v.volumeMl, v.sellingPrice, idx]
    );
  }
}

async function attachPourVariants(rows: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r['id']));
  const variants = await queryAll(
    `SELECT id, product_id, owner_id, label, volume_ml, selling_price, is_active, sort_order
     FROM product_pour_variants
     WHERE product_id = ANY($1::int[]) AND is_active = 1
     ORDER BY sort_order ASC, id ASC`,
    [ids]
  );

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

async function fetchSingleProductEnriched(productId: number): Promise<Record<string, unknown> | undefined> {
  const row = await queryOne(
    `SELECT p.*, c.name AS category_name, i.sealed_quantity, i.opened_bottles_count, i.remaining_volume_ml, i.unit_quantity
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN inventories i ON i.product_id = p.id
     WHERE p.id = $1`,
    [productId]
  );
  if (!row) return undefined;
  const enriched = await attachPourVariants([row]);
  return enriched[0];
}

async function ensureUniqueSku(
  ownerId: 'ADMIN_1' | 'ADMIN_2',
  requestedSku: string | undefined,
  excludeProductId?: number
): Promise<string> {
  const trimmed = (requestedSku ?? '').trim();
  if (trimmed) {
    const conflict = excludeProductId
      ? await queryOne(
          `SELECT id FROM products WHERE owner_id = $1 AND lower(sku) = lower($2) AND id != $3`,
          [ownerId, trimmed, excludeProductId]
        )
      : await queryOne(
          `SELECT id FROM products WHERE owner_id = $1 AND lower(sku) = lower($2)`,
          [ownerId, trimmed]
        );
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
    const conflict = await queryOne(
      `SELECT id FROM products WHERE owner_id = $1 AND lower(sku) = lower($2)`,
      [ownerId, candidate]
    );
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

// Serverless-safe image upload: uses Supabase Storage if configured, otherwise returns validated base64 data URL
inventoryRouter.post(
  '/upload-image',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const body = req.body as { dataUrl?: string };
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl.trim() : '';
    const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: 'Please upload a valid PNG, JPEG, WEBP, or GIF image.' });
      return;
    }

    const mimeSubtype = match[1]!;
    const ext = mimeSubtype === 'jpeg' ? 'jpg' : mimeSubtype;
    const contentType = `image/${mimeSubtype === 'jpg' ? 'jpeg' : mimeSubtype}`;
    const buffer = Buffer.from(match[2]!, 'base64');
    if (buffer.length === 0 || buffer.length > 2.5 * 1024 * 1024) {
      res.status(400).json({ error: 'Image file must be under 2.5 MB.' });
      return;
    }

    try {
      const publicUrl = await tryUploadToSupabaseStorage(buffer, contentType, ext);
      if (publicUrl) {
        res.status(201).json({ imageUrl: publicUrl });
        return;
      }
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to upload image to storage.' });
      return;
    }

    // Fallback for serverless environments without object storage: store validated base64 image URL directly in Postgres
    res.status(201).json({ imageUrl: dataUrl });
  })
);

inventoryRouter.get(
  '/categories',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const rows = await queryAll(`SELECT id, name, sort_order FROM categories ORDER BY sort_order ASC, name ASC`);
    res.json({ categories: rows });
  })
);

inventoryRouter.post(
  '/categories',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const body = req.body as { name?: string };
    const name = body.name?.trim();
    if (!name) {
      res.status(400).json({ error: 'Category name is required.' });
      return;
    }
    try {
      const id = await insertAndGetId(`INSERT INTO categories (name, sort_order) VALUES ($1, 50)`, [name]);
      await recordAudit({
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
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({ error: 'Category already exists.' });
        return;
      }
      throw err;
    }
  })
);

// Shared-access inventory listing: both admins can inspect all products or filter by owner (ADMIN_1 / ADMIN_2)
inventoryRouter.get(
  '/products',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const ownerFilter =
      req.query['owner'] === 'ADMIN_1' || req.query['owner'] === 'ADMIN_2' ? req.query['owner'] : 'ALL';
    const includeArchived = req.query['archived'] === 'true' ? 1 : 0;

    const rows = await queryAll(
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
      WHERE ($1::text = 'ALL' OR p.owner_id = $2::text)
        AND ($3::int = 1 OR p.is_archived = 0)
      ORDER BY p.name ASC`,
      [ownerFilter, ownerFilter, includeArchived]
    );

    res.json({ ownerId: ownerFilter, products: await attachPourVariants(rows) });
  })
);

inventoryRouter.post(
  '/products',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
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
      const createdId = await withTransaction(async () => {
        const sku = await ensureUniqueSku(ownerId, body.sku);

        const productId = await insertAndGetId(
          `INSERT INTO products (
            owner_id, category_id, name, sku, unit_type, bottle_size_ml, shot_size_ml,
            is_liquor, allow_shot_sales, purchase_price, buying_price_per_ml, selling_price, shot_selling_price,
            low_stock_threshold, image_url, created_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
          [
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
            req.user!.id,
          ]
        );

        await syncPourVariants(productId, ownerId, normalizedVariants);

        if (unitType === 'BOTTLE' || unitType === 'DRUM') {
          await query(
            `INSERT INTO inventories (product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity)
             VALUES ($1, $2, $3, $4, $5, 0)`,
            [productId, ownerId, initialQty, initialDrumMl > 0 ? 1 : 0, initialDrumMl]
          );
        } else {
          await query(
            `INSERT INTO inventories (product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity)
             VALUES ($1, $2, 0, 0, 0, $3)`,
            [productId, ownerId, initialQty]
          );
        }

        if (initialQty > 0) {
          const batchCost = round2(purchasePrice * initialQty);
          const batchId = await insertAndGetId(
            `INSERT INTO stock_batches (
              product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
              supplier_name, reference_note, created_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              productId,
              ownerId,
              initialQty,
              purchasePrice,
              batchCost,
              body.supplierName?.trim() || 'Opening Stock',
              body.referenceNote?.trim() || 'Initial Product Stock',
              req.user!.id,
            ]
          );

          if (unitType === 'BOTTLE' || unitType === 'DRUM') {
            for (let i = 1; i <= initialQty; i++) {
              await query(
                `INSERT INTO bottles (product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status)
                 VALUES ($1, $2, $3, $4, $5, $6, 'SEALED')`,
                [
                  productId,
                  ownerId,
                  batchId,
                  `${sku}-B${batchId}-${String(i).padStart(3, '0')}`,
                  bottleSizeMl,
                  bottleSizeMl,
                ]
              );
            }
          }

          await query(
            `INSERT INTO stock_movements (
              product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
            ) VALUES ($1, $2, 'PURCHASE', $3, $4, $5, $6, $7, $8)`,
            [
              productId,
              ownerId,
              initialQty,
              unitType === 'BOTTLE' || unitType === 'DRUM' ? initialQty * bottleSizeMl : 0,
              batchCost,
              body.referenceNote?.trim() || 'Initial stock on product registration',
              String(batchId),
              req.user!.id,
            ]
          );
        }

        if (unitType === 'DRUM' && initialDrumMl > 0) {
          const openDrumCost = round2(buyingPricePerMl * initialDrumMl);
          const openBatchId = await insertAndGetId(
            `INSERT INTO stock_batches (
              product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
              supplier_name, reference_note, created_by
            ) VALUES ($1, $2, 1, $3, $4, $5, $6, $7)`,
            [
              productId,
              ownerId,
              openDrumCost,
              openDrumCost,
              body.supplierName?.trim() || 'Opening Drum Volume',
              body.referenceNote?.trim() || `Initial Tapped Drum (${initialDrumMl}ml)`,
              req.user!.id,
            ]
          );
          const capMl = Math.max(bottleSizeMl, initialDrumMl);
          const openBottleId = await insertAndGetId(
            `INSERT INTO bottles (
              product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status, opened_at
            ) VALUES ($1, $2, $3, $4, $5, $6, 'OPENED', NOW())`,
            [productId, ownerId, openBatchId, `${sku}-DRUM-OPEN`, capMl, initialDrumMl]
          );

          await query(
            `INSERT INTO stock_movements (
              product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml,
              actual_value, reason, reference_id, created_by
            ) VALUES ($1, $2, $3, 'PURCHASE', 0, $4, $5, $6, $7, $8)`,
            [
              productId,
              ownerId,
              openBottleId,
              initialDrumMl,
              openDrumCost,
              `Initial open drum volume (${initialDrumMl}ml)`,
              String(openBatchId),
              req.user!.id,
            ]
          );
        }

        await recordAudit({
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

      res.status(201).json({ product: await fetchSingleProductEnriched(createdId) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create product.';
      res.status(message.includes('SKU') || isUniqueViolation(err) ? 409 : 400).json({ error: message });
    }
  })
);

// Edit product metadata ONLY — NEVER silently modifies stock quantities!
inventoryRouter.put(
  '/products/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const productId = Number(req.params['id']);
    const existing = await queryOne(`SELECT * FROM products WHERE id = $1`, [productId]);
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

    const existingVariantRows = await queryAll(
      `SELECT label, volume_ml, selling_price FROM product_pour_variants WHERE product_id = $1 ORDER BY sort_order ASC, id ASC`,
      [productId]
    );
    const existingVariants = existingVariantRows.map((v) => ({
      label: String(v['label']),
      volumeMl: Number(v['volume_ml']),
      sellingPrice: Number(v['selling_price']),
    }));

    const normalizedVariants =
      body.pourVariants !== undefined ||
      body.allowShotSales !== undefined ||
      body.shotSizeMl !== undefined ||
      body.shotSellingPrice !== undefined
        ? normalizePourVariantsInput(
            body.pourVariants ??
              (body.shotSizeMl === undefined && body.shotSellingPrice === undefined ? existingVariants : undefined),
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
      await withTransaction(async () => {
        const nextSku =
          body.sku !== undefined
            ? await ensureUniqueSku(ownerId, body.sku, productId)
            : (existing['sku'] as string | null);

        await query(
          `UPDATE products SET
            owner_id = $1, name = $2, sku = $3, category_id = $4, bottle_size_ml = $5, shot_size_ml = $6, allow_shot_sales = $7,
            purchase_price = $8, buying_price_per_ml = $9, selling_price = $10, shot_selling_price = $11, low_stock_threshold = $12,
            image_url = $13, is_archived = $14, updated_at = NOW()
           WHERE id = $15`,
          [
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
            productId,
          ]
        );

        if (ownerId !== String(existing['owner_id'])) {
          await query(`UPDATE inventories SET owner_id = $1, updated_at = NOW() WHERE product_id = $2`, [
            ownerId,
            productId,
          ]);
          await query(`UPDATE bottles SET owner_id = $1 WHERE product_id = $2`, [ownerId, productId]);
        }

        await syncPourVariants(productId, ownerId, normalizedVariants);

        await recordAudit({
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

      res.json({ product: await fetchSingleProductEnriched(productId) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update product.';
      res.status(message.includes('SKU') || isUniqueViolation(err) ? 409 : 400).json({ error: message });
    }
  })
);

// Safe Delete: allowed only when product has zero sales or waiter issuance history
inventoryRouter.delete(
  '/products/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const productId = Number(req.params['id']);
    const existing = await queryOne(`SELECT * FROM products WHERE id = $1`, [productId]);
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const ownerId = String(existing['owner_id']) as 'ADMIN_1' | 'ADMIN_2';

    const saleRef = await queryOne(`SELECT COUNT(*) AS cnt FROM sale_items WHERE product_id = $1`, [productId]);
    const waiterRef = await queryOne(`SELECT COUNT(*) AS cnt FROM waiter_issuance_items WHERE product_id = $1`, [
      productId,
    ]);
    const retRef = await queryOne(`SELECT COUNT(*) AS cnt FROM waiter_returns WHERE product_id = $1`, [productId]);
    const incRef = await queryOne(`SELECT COUNT(*) AS cnt FROM waiter_incidents WHERE product_id = $1`, [productId]);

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

    await withTransaction(async () => {
      await query(`DELETE FROM stock_movements WHERE product_id = $1`, [productId]);
      await query(`DELETE FROM bottles WHERE product_id = $1`, [productId]);
      await query(`DELETE FROM stock_batches WHERE product_id = $1`, [productId]);
      await query(`DELETE FROM suspended_order_items WHERE product_id = $1`, [productId]);
      await query(`DELETE FROM product_pour_variants WHERE product_id = $1`, [productId]);
      await query(`DELETE FROM inventories WHERE product_id = $1`, [productId]);
      await query(`DELETE FROM products WHERE id = $1`, [productId]);

      await recordAudit({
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
  })
);

inventoryRouter.post(
  '/products/:id/load-stock',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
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

    const product = await queryOne(`SELECT * FROM products WHERE id = $1`, [productId]);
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

    await withTransaction(async () => {
      const sku = String(product['sku'] || `P${productId}`);

      if (qty > 0) {
        const unitCost =
          body.unitPurchaseCost !== undefined && Number(body.unitPurchaseCost) >= 0
            ? round2(Number(body.unitPurchaseCost))
            : Number(product['purchase_price']);
        const totalCost = round2(unitCost * qty);

        const batchId = await insertAndGetId(
          `INSERT INTO stock_batches (
            product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
            supplier_name, reference_note, created_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [productId, ownerId, qty, unitCost, totalCost, supplierName, referenceNote, req.user!.id]
        );

        if (unitType === 'BOTTLE' || unitType === 'DRUM') {
          for (let i = 1; i <= qty; i++) {
            await query(
              `INSERT INTO bottles (product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status)
               VALUES ($1, $2, $3, $4, $5, $6, 'SEALED')`,
              [
                productId,
                ownerId,
                batchId,
                `${sku}-B${batchId}-${String(i).padStart(3, '0')}`,
                bottleSizeMl,
                bottleSizeMl,
              ]
            );
          }
          await query(
            `UPDATE inventories SET sealed_quantity = sealed_quantity + $1, updated_at = NOW() WHERE product_id = $2`,
            [qty, productId]
          );
        } else {
          await query(
            `UPDATE inventories SET unit_quantity = unit_quantity + $1, updated_at = NOW() WHERE product_id = $2`,
            [qty, productId]
          );
        }

        if (body.unitPurchaseCost !== undefined && Number(body.unitPurchaseCost) >= 0) {
          const nextPerMl =
            unitType === 'DRUM' && bottleSizeMl > 0
              ? round4(unitCost / bottleSizeMl)
              : Number(product['buying_price_per_ml'] ?? 0);
          await query(
            `UPDATE products SET purchase_price = $1, buying_price_per_ml = $2, updated_at = NOW() WHERE id = $3`,
            [unitCost, nextPerMl, productId]
          );
        }

        await query(
          `INSERT INTO stock_movements (
            product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
          ) VALUES ($1, $2, 'PURCHASE', $3, $4, $5, $6, $7, $8)`,
          [
            productId,
            ownerId,
            qty,
            unitType === 'BOTTLE' || unitType === 'DRUM' ? qty * bottleSizeMl : 0,
            totalCost,
            supplierName ? `${referenceNote} (${supplierName})` : referenceNote,
            String(batchId),
            req.user!.id,
          ]
        );

        await recordAudit({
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

        const batchId = await insertAndGetId(
          `INSERT INTO stock_batches (
            product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
            supplier_name, reference_note, created_by
          ) VALUES ($1, $2, 1, $3, $4, $5, $6, $7)`,
          [
            productId,
            ownerId,
            totalMlCost,
            totalMlCost,
            supplierName,
            `${referenceNote} (+${volumeMlAdded}ml)`,
            req.user!.id,
          ]
        );

        const openDrum = await queryOne(
          `SELECT * FROM bottles WHERE product_id = $1 AND status = 'OPENED' ORDER BY id ASC LIMIT 1`,
          [productId]
        );
        let targetBottleId: number;
        if (openDrum) {
          targetBottleId = Number(openDrum['id']);
          const nextRem = Number(openDrum['remaining_ml']) + volumeMlAdded;
          const nextCap = Math.max(Number(openDrum['capacity_ml']), nextRem);
          await query(`UPDATE bottles SET remaining_ml = $1, capacity_ml = $2 WHERE id = $3`, [
            nextRem,
            nextCap,
            targetBottleId,
          ]);
        } else {
          const capMl = Math.max(bottleSizeMl, volumeMlAdded);
          targetBottleId = await insertAndGetId(
            `INSERT INTO bottles (
              product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status, opened_at
            ) VALUES ($1, $2, $3, $4, $5, $6, 'OPENED', NOW())`,
            [productId, ownerId, batchId, `${sku}-DRUM-${batchId}`, capMl, volumeMlAdded]
          );
        }

        const agg = await queryOne(
          `SELECT
            SUM(CASE WHEN status = 'SEALED' THEN 1 ELSE 0 END) AS sealed_cnt,
            SUM(CASE WHEN status = 'OPENED' THEN 1 ELSE 0 END) AS opened_cnt,
            COALESCE(SUM(CASE WHEN status = 'OPENED' THEN remaining_ml ELSE 0 END), 0) AS rem_ml
           FROM bottles WHERE product_id = $1`,
          [productId]
        );

        await query(
          `UPDATE inventories
           SET sealed_quantity = $1, opened_bottles_count = $2, remaining_volume_ml = $3, updated_at = NOW()
           WHERE product_id = $4`,
          [
            Number(agg?.['sealed_cnt'] ?? 0),
            Number(agg?.['opened_cnt'] ?? 0),
            Number(agg?.['rem_ml'] ?? 0),
            productId,
          ]
        );

        if (body.buyingPricePerMl !== undefined && Number(body.buyingPricePerMl) >= 0) {
          await query(
            `UPDATE products SET buying_price_per_ml = $1, purchase_price = $2, updated_at = NOW() WHERE id = $3`,
            [costPerMl, round2(costPerMl * bottleSizeMl), productId]
          );
        }

        await query(
          `INSERT INTO stock_movements (
            product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
          ) VALUES ($1, $2, $3, 'PURCHASE', 0, $4, $5, $6, $7, $8)`,
          [
            productId,
            ownerId,
            targetBottleId,
            volumeMlAdded,
            totalMlCost,
            supplierName ? `${referenceNote} (+${volumeMlAdded}ml · ${supplierName})` : `${referenceNote} (+${volumeMlAdded}ml)`,
            String(batchId),
            req.user!.id,
          ]
        );

        await recordAudit({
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
        await query(`UPDATE products SET image_url = $1, updated_at = NOW() WHERE id = $2`, [nextImg, productId]);
      }
    });

    res.json({ product: await fetchSingleProductEnriched(productId) });
  })
);

// Owner-distinguished CSV product import & SKU matching (updates matching SKU metadata WITHOUT overwriting stock!)
inventoryRouter.post(
  '/import-csv',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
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

    for (let idx = 0; idx < rawRows.length; idx++) {
      const raw = rawRows[idx]!;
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
        await withTransaction(async () => {
          let categoryId: number | null = null;
          if (categoryName) {
            const existingCat = await queryOne(`SELECT id FROM categories WHERE lower(name) = lower($1)`, [categoryName]);
            if (existingCat) {
              categoryId = Number(existingCat['id']);
            } else {
              categoryId = await insertAndGetId(`INSERT INTO categories (name, sort_order) VALUES ($1, 50)`, [
                categoryName,
              ]);
            }
          }

          const existing = skuInput
            ? await queryOne(`SELECT * FROM products WHERE owner_id = $1 AND lower(sku) = lower($2)`, [
                rowOwnerId,
                skuInput,
              ])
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
            round4(
              getNum('buying_price_per_ml', 'buyingpriceperml', 'cost_per_ml') ??
                (existing ? Number(existing['buying_price_per_ml']) : 0)
            )
          );
          let purchasePrice = Math.max(
            0,
            round2(
              getNum('buying_price', 'purchase_price', 'purchaseprice') ??
                (existing ? Number(existing['purchase_price']) : 0)
            )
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
          const shotSizeMl = Math.max(
            0,
            Math.round(getNum('shot_size_ml', 'shotsizeml') ?? (existing ? Number(existing['shot_size_ml']) : 30))
          );
          const shotSellingPrice = Math.max(
            0,
            round2(
              getNum('shot_selling_price', 'shotsellingprice') ??
                (existing ? Number(existing['shot_selling_price']) : 0)
            )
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

            await query(
              `UPDATE products SET
                name = $1, category_id = COALESCE($2::int, category_id), bottle_size_ml = $3,
                purchase_price = $4, buying_price_per_ml = $5, selling_price = $6,
                low_stock_threshold = $7, allow_shot_sales = $8,
                shot_size_ml = $9, shot_selling_price = $10, updated_at = NOW()
               WHERE id = $11 AND owner_id = $12`,
              [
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
                rowOwnerId,
              ]
            );

            if (nextVariants.length > 0) {
              await syncPourVariants(prodId, rowOwnerId, nextVariants);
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

          const sku = await ensureUniqueSku(rowOwnerId, skuInput || undefined);
          const initialQty = Math.max(
            0,
            Math.round(getNum('initial_qty', 'initial_quantity', 'initialquantity', 'stock') ?? 0)
          );
          const initialDrumMl =
            unitType === 'DRUM' ? Math.max(0, Math.round(getNum('initial_ml', 'initial_drum_ml', 'current_ml') ?? 0)) : 0;

          const productId = await insertAndGetId(
            `INSERT INTO products (
              owner_id, category_id, name, sku, unit_type, bottle_size_ml, shot_size_ml,
              is_liquor, allow_shot_sales, purchase_price, buying_price_per_ml, selling_price, shot_selling_price,
              low_stock_threshold, created_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
            [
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
              req.user!.id,
            ]
          );
          await syncPourVariants(productId, rowOwnerId, nextVariants);

          if (unitType === 'BOTTLE' || unitType === 'DRUM') {
            await query(
              `INSERT INTO inventories (product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity)
               VALUES ($1, $2, $3, $4, $5, 0)`,
              [productId, rowOwnerId, initialQty, initialDrumMl > 0 ? 1 : 0, initialDrumMl]
            );
          } else {
            await query(
              `INSERT INTO inventories (product_id, owner_id, sealed_quantity, opened_bottles_count, remaining_volume_ml, unit_quantity)
               VALUES ($1, $2, 0, 0, 0, $3)`,
              [productId, rowOwnerId, initialQty]
            );
          }

          if (initialQty > 0) {
            const totalCost = round2(purchasePrice * initialQty);
            const batchId = await insertAndGetId(
              `INSERT INTO stock_batches (
                product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
                supplier_name, reference_note, created_by
              ) VALUES ($1, $2, $3, $4, $5, 'CSV Import', 'Initial CSV Import Stock', $6)`,
              [productId, rowOwnerId, initialQty, purchasePrice, totalCost, req.user!.id]
            );
            if (unitType === 'BOTTLE' || unitType === 'DRUM') {
              for (let i = 1; i <= initialQty; i++) {
                await query(
                  `INSERT INTO bottles (product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status)
                   VALUES ($1, $2, $3, $4, $5, $6, 'SEALED')`,
                  [productId, rowOwnerId, batchId, `${sku}-B${batchId}-${String(i).padStart(3, '0')}`, bottleSizeMl, bottleSizeMl]
                );
              }
            }
            await query(
              `INSERT INTO stock_movements (
                product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
              ) VALUES ($1, $2, 'PURCHASE', $3, $4, $5, 'Initial stock via CSV import', $6, $7)`,
              [
                productId,
                rowOwnerId,
                initialQty,
                unitType === 'BOTTLE' || unitType === 'DRUM' ? initialQty * bottleSizeMl : 0,
                totalCost,
                String(batchId),
                req.user!.id,
              ]
            );
          }

          if (unitType === 'DRUM' && initialDrumMl > 0) {
            const openCost = round2(buyingPricePerMl * initialDrumMl);
            const batchId = await insertAndGetId(
              `INSERT INTO stock_batches (
                product_id, owner_id, quantity_added, unit_purchase_cost, total_cost,
                supplier_name, reference_note, created_by
              ) VALUES ($1, $2, 1, $3, $4, 'CSV Import', 'Initial Drum Volume (CSV)', $5)`,
              [productId, rowOwnerId, openCost, openCost, req.user!.id]
            );
            const bottleId = await insertAndGetId(
              `INSERT INTO bottles (product_id, owner_id, batch_id, bottle_code, capacity_ml, remaining_ml, status, opened_at)
               VALUES ($1, $2, $3, $4, $5, $6, 'OPENED', NOW())`,
              [productId, rowOwnerId, batchId, `${sku}-DRUM-OPEN`, Math.max(bottleSizeMl, initialDrumMl), initialDrumMl]
            );
            await query(
              `INSERT INTO stock_movements (
                product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, actual_value, reason, reference_id, created_by
              ) VALUES ($1, $2, $3, 'PURCHASE', 0, $4, $5, 'Initial open drum ml via CSV import', $6, $7)`,
              [productId, rowOwnerId, bottleId, initialDrumMl, openCost, String(batchId), req.user!.id]
            );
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
    }

    await recordAudit({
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
  })
);

inventoryRouter.get(
  '/products/:id/bottles',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const productId = Number(req.params['id']);
    const product = await queryOne(`SELECT * FROM products WHERE id = $1`, [productId]);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const bottles = await queryAll(
      `SELECT * FROM bottles
       WHERE product_id = $1
       ORDER BY CASE status WHEN 'OPENED' THEN 0 WHEN 'SEALED' THEN 1 ELSE 2 END, id ASC`,
      [productId]
    );
    res.json({ bottles });
  })
);

inventoryRouter.post(
  '/products/:id/open-bottle',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const productId = Number(req.params['id']);
    const product = await queryOne(`SELECT * FROM products WHERE id = $1`, [productId]);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const ownerId = String(product['owner_id']) as 'ADMIN_1' | 'ADMIN_2';

    const opened = await withTransaction(async () => {
      const sealed = await queryOne(
        `SELECT * FROM bottles WHERE product_id = $1 AND status = 'SEALED' ORDER BY id ASC LIMIT 1`,
        [productId]
      );
      if (!sealed) return null;

      const bottleId = Number(sealed['id']);
      const capacityMl = Number(sealed['capacity_ml']);
      await query(`UPDATE bottles SET status = 'OPENED', opened_at = NOW() WHERE id = $1`, [bottleId]);

      await query(
        `UPDATE inventories SET
          sealed_quantity = GREATEST(0, sealed_quantity - 1),
          opened_bottles_count = opened_bottles_count + 1,
          remaining_volume_ml = remaining_volume_ml + $1,
          updated_at = NOW()
         WHERE product_id = $2`,
        [capacityMl, productId]
      );

      await query(
        `INSERT INTO stock_movements (
          product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, created_by
        ) VALUES ($1, $2, $3, 'OPEN_BOTTLE', -1, $4, 'Bottle opened for pour/shot sales', $5)`,
        [productId, ownerId, bottleId, capacityMl, req.user!.id]
      );

      await recordAudit({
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
  })
);

inventoryRouter.post(
  '/products/:id/reconcile',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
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

    const product = await queryOne(`SELECT * FROM products WHERE id = $1`, [productId]);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const ownerId = String(product['owner_id']) as 'ADMIN_1' | 'ADMIN_2';

    const actualVal = Math.round(Number(body.actualValue));
    const reason = body.reason.trim();

    const result = await withTransaction(async () => {
      if (body.targetType === 'OPENED_BOTTLE_ML' && body.bottleId) {
        const bottle = await queryOne(`SELECT * FROM bottles WHERE id = $1 AND product_id = $2`, [
          body.bottleId,
          productId,
        ]);
        if (!bottle) return { error: 'Container not found.' };
        if (String(bottle['status']) !== 'OPENED') {
          return { error: 'Only OPENED containers can have remaining volume reconciled.' };
        }
        const capacity = Number(bottle['capacity_ml']);
        const clampedActual = Math.min(capacity, Math.max(0, actualVal));
        const expected = Number(bottle['remaining_ml']);
        const diff = clampedActual - expected;
        const newStatus = clampedActual === 0 ? 'EMPTY' : 'OPENED';

        await query(
          `UPDATE bottles
           SET remaining_ml = $1,
               status = $2,
               emptied_at = CASE WHEN $3::text = 'EMPTY' THEN NOW() ELSE NULL END
           WHERE id = $4`,
          [clampedActual, newStatus, newStatus, body.bottleId]
        );

        const agg = await queryOne(
          `SELECT
            SUM(CASE WHEN status = 'OPENED' THEN 1 ELSE 0 END) AS opened_cnt,
            COALESCE(SUM(CASE WHEN status = 'OPENED' THEN remaining_ml ELSE 0 END), 0) AS rem_ml
           FROM bottles WHERE product_id = $1`,
          [productId]
        );

        await query(
          `UPDATE inventories SET opened_bottles_count = $1, remaining_volume_ml = $2, updated_at = NOW() WHERE product_id = $3`,
          [Number(agg?.['opened_cnt'] ?? 0), Number(agg?.['rem_ml'] ?? 0), productId]
        );

        await query(
          `INSERT INTO stock_movements (
            product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml,
            expected_value, actual_value, reason, created_by
          ) VALUES ($1, $2, $3, 'RECONCILIATION', 0, $4, $5, $6, $7, $8)`,
          [productId, ownerId, body.bottleId, diff, expected, clampedActual, reason, req.user!.id]
        );

        await recordAudit({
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

      const inv = await queryOne(`SELECT * FROM inventories WHERE product_id = $1`, [productId]);
      const unitType = String(product['unit_type']);
      if (unitType === 'BOTTLE' || unitType === 'DRUM') {
        const expected = Number(inv?.['sealed_quantity'] ?? 0);
        const diff = actualVal - expected;
        if (diff > 0) {
          const sku = String(product['sku'] || `P${productId}`);
          for (let i = 1; i <= diff; i++) {
            await query(
              `INSERT INTO bottles (product_id, owner_id, bottle_code, capacity_ml, remaining_ml, status)
               VALUES ($1, $2, $3, $4, $5, 'SEALED')`,
              [
                productId,
                ownerId,
                `${sku}-REC-${Date.now().toString(36).slice(-4)}-${i}`,
                Number(product['bottle_size_ml']),
                Number(product['bottle_size_ml']),
              ]
            );
          }
        } else if (diff < 0) {
          const toRemove = Math.abs(diff);
          const sealedRows = await queryAll(
            `SELECT id FROM bottles WHERE product_id = $1 AND status = 'SEALED' ORDER BY id DESC LIMIT $2`,
            [productId, toRemove]
          );
          for (const b of sealedRows) {
            await query(`UPDATE bottles SET status = 'EMPTY', remaining_ml = 0, emptied_at = NOW() WHERE id = $1`, [
              Number(b['id']),
            ]);
          }
        }
        await query(`UPDATE inventories SET sealed_quantity = $1, updated_at = NOW() WHERE product_id = $2`, [
          actualVal,
          productId,
        ]);
        await query(
          `INSERT INTO stock_movements (
            product_id, owner_id, movement_type, quantity_delta, volume_delta_ml,
            expected_value, actual_value, reason, created_by
          ) VALUES ($1, $2, 'RECONCILIATION', $3, $4, $5, $6, $7, $8)`,
          [productId, ownerId, diff, diff * Number(product['bottle_size_ml']), expected, actualVal, reason, req.user!.id]
        );

        await recordAudit({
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
      await query(`UPDATE inventories SET unit_quantity = $1, updated_at = NOW() WHERE product_id = $2`, [
        actualVal,
        productId,
      ]);
      await query(
        `INSERT INTO stock_movements (
          product_id, owner_id, movement_type, quantity_delta, volume_delta_ml,
          expected_value, actual_value, reason, created_by
        ) VALUES ($1, $2, 'RECONCILIATION', $3, 0, $4, $5, $6, $7)`,
        [productId, ownerId, diff, expected, actualVal, reason, req.user!.id]
      );

      await recordAudit({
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
  })
);

inventoryRouter.get(
  '/movements',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const ownerFilter =
      req.query['owner'] === 'ADMIN_1' || req.query['owner'] === 'ADMIN_2' ? req.query['owner'] : 'ALL';
    const productId = req.query['productId'] ? Number(req.query['productId']) : null;
    const rows = await queryAll(
      `SELECT m.*, p.name AS product_name, p.sku, p.unit_type, b.bottle_code,
              pr.full_name AS actor_name, sb.supplier_name, sb.total_cost AS batch_total_cost, sb.reference_note AS batch_note
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       LEFT JOIN bottles b ON b.id = m.bottle_id
       LEFT JOIN profiles pr ON pr.id = m.created_by
       LEFT JOIN stock_batches sb ON m.movement_type = 'PURCHASE' AND sb.id::text = m.reference_id
       WHERE ($1::text = 'ALL' OR m.owner_id = $2::text)
         AND ($3::int IS NULL OR m.product_id = $4::int)
       ORDER BY m.id DESC
       LIMIT 150`,
      [ownerFilter, ownerFilter, productId, productId]
    );
    res.json({ movements: rows });
  })
);
